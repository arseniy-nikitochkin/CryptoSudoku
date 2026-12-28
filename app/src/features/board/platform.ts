import { useSyncExternalStore } from "react";

const noSubscription = () => () => {};

function isApple(): boolean {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform ?? navigator.platform ?? "";
  return /mac|iphone|ipad|ipod/i.test(platform);
}

/**
 * The label of the shortcut modifier: "⌘" on Apple devices, "Ctrl" elsewhere.
 * The server and the first client render say "Ctrl", so hydration matches.
 */
export function useModKey(): "⌘" | "Ctrl" {
  return useSyncExternalStore(
    noSubscription,
    () => (isApple() ? "⌘" : "Ctrl"),
    () => "Ctrl",
  );
}
