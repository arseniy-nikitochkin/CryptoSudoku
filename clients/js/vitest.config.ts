import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    // Each file starts its own LiteSVM instances; the native module is not shared.
    testTimeout: 60_000,
  },
});
