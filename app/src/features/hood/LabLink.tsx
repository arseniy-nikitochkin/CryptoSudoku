/**
 * The link from a proof operation's entry in the view of on-chain activity to
 * the Proof lab for its proof system (spec 8). A router link inside the app,
 * and a plain link where no router is mounted, such as a component test.
 */

import { Link, useRouter } from "@tanstack/react-router";
import { cn } from "../../lib/cn.ts";
import { PROOF_SYSTEM_LABELS } from "../../ui/Badge.tsx";
import { IconArrowRight } from "../../ui/icons.tsx";
import type { HoodSystem } from "./model.ts";

/** Props of {@link LabLink}. */
export type LabLinkProps = {
  system: HoodSystem;
  className?: string;
};

const linkClass =
  "group inline-flex items-center gap-1.5 self-start rounded-sm text-accent text-sm transition-quiet hover:text-ink";

/** "How Groth16 works", to `/lab?system=groth16`. */
export function LabLink({ system, className }: LabLinkProps) {
  const router = useRouter({ warn: false });
  const body = (
    <>
      How {PROOF_SYSTEM_LABELS[system]} works
      <IconArrowRight
        size={14}
        className="transition-transform duration-(--dur-base) group-hover:translate-x-0.5"
      />
    </>
  );
  if (!router)
    return (
      <a href={`/lab?system=${system}`} data-lab-link={system} className={cn(linkClass, className)}>
        {body}
      </a>
    );
  return (
    <Link to="/lab" search={{ system }} data-lab-link={system} className={cn(linkClass, className)}>
      {body}
    </Link>
  );
}
