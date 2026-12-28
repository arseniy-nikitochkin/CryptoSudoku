/**
 * Setup file: the tests of the simulation, which was once what a first visit opened, run as a
 * visitor who chose it. A test of a first visit removes this memory (`firstVisit()`), and one
 * that starts by clearing storage also gets the default of a first visit.
 */
import { beforeEach } from "vitest";
import { rememberNetwork } from "./defaultNetwork.ts";

beforeEach(() => {
  if (typeof window !== "undefined") rememberNetwork("simulation");
});
