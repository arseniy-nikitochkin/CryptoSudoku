import { Suspense, useState } from "react";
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
 * then its short address. It opens the account menu. It has one width in every
 * state, so the server's placeholder and the real button are the same size.
 */
export function WalletButton({ block = false }: { block?: boolean }) {
  const { signer } = useSignerState();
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
        icon={signer ? <Dot className="bg-success" /> : <IconWallet size={16} />}
        {...intentHandlers(warmWalletMenu)}
        onClick={() => {
          setOpened(true);
          setOpen(true);
        }}
      >
        <span className={cn(signer && "tabular font-mono")}>
          {signer ? shortenAddress(signer.address, 4) : "Connect"}
        </span>
      </Button>
      {opened ? (
        <Suspense fallback={null}>
          <WalletMenu open={open} onOpenChange={setOpen} />
        </Suspense>
      ) : null}
    </>
  );
}
