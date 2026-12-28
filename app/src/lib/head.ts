import { siteUrl } from "../config.ts";

/**
 * The head of one page: its title, its canonical link and its Open Graph URL
 * and title. Meta tags of a child route replace the root's by name or
 * property; links add up, so only leaf routes call this.
 */
export function pageHead({ title, path }: { title?: string; path: string }) {
  const full = title ? `${title} · Sudoku Bounty` : "Sudoku Bounty";
  const url = siteUrl(path);
  return {
    meta: [
      { title: full },
      { property: "og:title", content: full },
      { property: "og:url", content: url },
    ],
    links: [{ rel: "canonical", href: url }],
  };
}
