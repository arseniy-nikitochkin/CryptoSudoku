// @vitest-environment node
/** On the server, where there is no window and no storage, the default network is chosen. */

import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DEFAULT_NETWORK } from "../helpers/defaultNetwork.ts";

describe("the server render of the network switch", () => {
  it("has no window and chooses the default network", async () => {
    expect(typeof window).toBe("undefined");
    const { NetworkSwitch } = await import("../../src/layout/NetworkSwitch.tsx");
    const html = renderToString(<NetworkSwitch />);
    const checked = [...html.matchAll(/<input[^>]*>/g)]
      .map((m) => m[0])
      .filter((tag) => /\schecked(=|\s|>|\/)/.test(tag))
      .map((tag) => /value="([^"]+)"/.exec(tag)?.[1]);
    expect(checked).toEqual([DEFAULT_NETWORK]);
  });
});
