import { linkOptions } from "@tanstack/react-router";

/** The main navigation, in order. Shared by the header, the tab bar and idle preloading. */
export const mainNav = linkOptions([
  { to: "/bounties", label: "Solve", short: "Solve", icon: "grid" },
  { to: "/create", label: "Create", short: "Create", icon: "plus" },
  { to: "/me", label: "Dashboard", short: "Dashboard", icon: "user" },
  { to: "/how", label: "How it works", short: "How", icon: "flow" },
  { to: "/lab", label: "Lab", short: "Lab", icon: "lab" },
] as const);

/** One entry of {@link mainNav}. */
export type MainNavItem = (typeof mainNav)[number];
