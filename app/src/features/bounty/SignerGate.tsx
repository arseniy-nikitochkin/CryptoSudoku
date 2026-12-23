import { useState } from "react";
import { Button } from "../../ui/Button.tsx";
import { chooseDemoKey } from "../wallet/signer.ts";
import { ErrorNotice } from "./ErrorNotice.tsx";

/**
 * Shown where an action needs an account and none is chosen. A demo key is one
 * press away; a wallet is connected from the header.
 */
export function SignerGate({ action }: { action: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <div className="flex flex-col items-start gap-3" data-signer-gate="">
      <p className="text-ink-muted text-sm">
        Choose who acts to {action}. Use a demo key made in this browser, or connect a wallet from
        the header.
      </p>
      <Button
        variant="quiet"
        loading={busy}
        onClick={() => {
          setBusy(true);
          setError(null);
          chooseDemoKey()
            .catch(setError)
            .finally(() => setBusy(false));
        }}
      >
        Use a demo key
      </Button>
      <ErrorNotice error={error} />
    </div>
  );
}
