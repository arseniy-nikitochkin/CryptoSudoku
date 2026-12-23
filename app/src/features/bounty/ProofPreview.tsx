import { useState } from "react";
import type { ProveAndSubmitResult } from "../../chain/gateway.ts";
import { schemeById } from "../../chain/schemes.ts";
import { Badge } from "../../ui/Badge.tsx";
import { Button } from "../../ui/Button.tsx";
import { Field, Select } from "../../ui/Field.tsx";
import type { ActionState } from "../bounty/useChainAction.ts";
import { ErrorNotice } from "./ErrorNotice.tsx";

/*
 * TEMPORARY. The proof feature's "Prove with" menu (features/proof) replaces
 * this select and button. Until then the solver page offers a minimal accessible
 * choice of the bounty's accepted schemes and a button that calls
 * `proveAndSubmit`, which proves with a stub prover (spec 8, proof-mode preview).
 */

/** A scheme choice and a "Prove and submit" button, labelled as a preview with a stub prover. */
export function ProofPreview({
  acceptedSchemes,
  state,
  onSubmit,
}: {
  acceptedSchemes: readonly number[];
  state: ActionState<ProveAndSubmitResult>;
  onSubmit: (scheme: number) => void;
}) {
  const [chosen, setChosen] = useState<number | null>(null);
  const scheme = chosen ?? acceptedSchemes[0] ?? null;
  return (
    <div className="flex flex-col gap-3" data-proof-preview="temporary">
      <p className="flex flex-wrap items-center gap-2 text-ink-muted text-sm">
        <Badge appearance="outline">Preview</Badge>
        Stub prover: it makes random bytes, not a proof.
      </p>
      <Field label="Proof scheme">
        <Select
          value={scheme ?? ""}
          onChange={(event) => setChosen(Number(event.target.value))}
          disabled={acceptedSchemes.length === 0}
        >
          {acceptedSchemes.map((id) => (
            <option key={id} value={id}>
              {schemeById(id)?.label ?? `Scheme ${id}`}
            </option>
          ))}
        </Select>
      </Field>
      <Button
        variant="primary"
        block
        loading={state.status === "running"}
        disabled={scheme === null}
        onClick={() => {
          if (scheme !== null) onSubmit(scheme);
        }}
      >
        Prove and submit
      </Button>
      {state.status === "failed" ? <ErrorNotice error={state.error} /> : null}
    </div>
  );
}
