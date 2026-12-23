import { Button } from "../ui/Button.tsx";
import { IconWallet } from "../ui/icons.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";

/**
 * Slot for the wallet connection (Wallet Standard, spec 8). A placeholder until
 * it is wired; the chain work replaces this component.
 */
export function WalletButton({ block = false }: { block?: boolean }) {
  return (
    <Tooltip content="Wallet connection is not wired yet. The simulation will act for a key made in this browser.">
      <Button variant="quiet" size="sm" block={block} disabled icon={<IconWallet size={16} />}>
        Connect
      </Button>
    </Tooltip>
  );
}
