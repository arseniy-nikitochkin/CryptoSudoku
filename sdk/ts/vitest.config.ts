import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    // Each file starts its own LiteSVM instances; files run in parallel.
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
