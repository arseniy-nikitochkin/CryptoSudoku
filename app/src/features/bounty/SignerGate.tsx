import { useState } from "react";
import { Button } from "../../ui/Button.tsx";
import { EmptyState } from "../../ui/EmptyState.tsx";
import { chooseDemoKey } from "../wallet/signer.ts";
import { ErrorNotice } from "./ErrorNotice.tsx";

/**
 * Shown where an action needs an account and none is chosen. A demo key is one
 * press away; a wallet is connected from the header. `fill` makes it the whole
 * view of a list, as on the account page; otherwise it sits inline in a form.
 */
export function SignerGate({ action, fill = false }: { action: string; fill?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const choose = (
    <Button
      variant={fill ? "primary" : "quiet"}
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
  );
  if (fill) {
    return (
      <EmptyState name="signer" figure="box" title="Choose an account first" actions={choose}>
        <p data-signer-gate="">
          Choose who acts to {action}. Use a demo key made in this browser, or connect a wallet from
          the header.
        </p>
        <ErrorNotice error={error} className="mt-3" />
      </EmptyState>
    );
  }
  return (
    <div className="flex flex-col items-start gap-3" data-signer-gate="">
      <p className="text-ink-muted text-sm">
        Choose who acts to {action}. Use a demo key made in this browser, or connect a wallet from
        the header.
      </p>
      {choose}
      <ErrorNotice error={error} />
    </div>
  );
}
