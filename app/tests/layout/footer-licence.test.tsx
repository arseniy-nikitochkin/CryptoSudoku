/**
 * The footer's licence and source link (spec 15.15 "Licence"): snarkjs is under GPL-3.0, so the web
 * app, which ships it, is under GPL-3.0 too, "and the app's footer links to its source code".
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { mountApp } from "../helpers/app.tsx";

afterEach(() => cleanup());

const APP = join(dirname(fileURLToPath(import.meta.url)), "../..");

describe("the footer", () => {
  it("says the app is free software under GPL-3.0 and links to its source code", async () => {
    await mountApp("/how");
    const footer = document.querySelector("footer");
    expect(footer).not.toBeNull();
    expect(footer?.textContent).toMatch(/GPL-3\.0/);
    const link = [...(footer?.querySelectorAll("a") ?? [])].find((a) =>
      /source code/i.test(a.textContent ?? ""),
    );
    expect(link, "a link named source code in the footer").toBeDefined();
    const href = link?.getAttribute("href") ?? "";
    expect(href).toMatch(/^https:\/\/github\.com\/[^/]+\/[^/]+$/);
    expect(href).not.toMatch(/^#|^\//);
  });

  it("is on the bounties page too: the source link is there", async () => {
    await mountApp("/bounties");
    expect(document.querySelector("footer a[href^='https://']")?.textContent).toMatch(
      /source code/i,
    );
  });
});

describe("the licence of the app", () => {
  it("is GPL-3.0 in its package and in its licence file", () => {
    const pkg = JSON.parse(readFileSync(join(APP, "package.json"), "utf8")) as { license: string };
    expect(pkg.license).toBe("GPL-3.0-only");
    const text = readFileSync(join(APP, "LICENSE"), "utf8");
    expect(text).toMatch(/GNU GENERAL PUBLIC LICENSE/);
    expect(text).toMatch(/Version 3, 29 June 2007/);
  });
});
